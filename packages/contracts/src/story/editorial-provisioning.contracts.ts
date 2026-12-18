import type { StoryResponse } from "./story.contracts.js";

type EditorialSourceType = "RSS" | "API" | "WEBSITE" | "YOUTUBE_CHANNEL" | "MANUAL";
type SourceItemSafetyDecision = "SAFE" | "BLOCKED";
type StoryFactType = "DATE" | "NUMBER" | "QUOTE" | "CLAIM" | "CONTEXT";
type StorySourceRole = "PRIMARY" | "CORROBORATING" | "CONTEXT" | "CONTRADICTING";

export interface CreateEditorialSourceRequest {
  id: string;
  workspaceId: string;
  name: string;
  sourceType: EditorialSourceType;
  baseUrl?: string | null;
  language?: string | null;
  trustScore: number;
}
export interface EditorialSourceResponse {
  id: string;
  workspaceId: string;
  name: string;
  sourceType: EditorialSourceType;
  baseUrl: string | null;
  language: string | null;
  trustScore: number;
  status: "ACTIVE";
  createdAt: string;
}
export interface CreateEditorialSourceItemRequest {
  id: string;
  workspaceId: string;
  externalId?: string | null;
  canonicalUrl: string;
  title: string;
  publishedAt?: string | null;
  contentText: string;
}
export interface DecideSourceItemSafetyRequest {
  workspaceId: string;
  decision: SourceItemSafetyDecision;
}
export interface EditorialSourceItemResponse {
  id: string;
  sourceId: string;
  externalId: string | null;
  canonicalUrl: string;
  title: string;
  publishedAt: string | null;
  fetchedAt: string;
  contentText: string;
  contentHash: string;
  safetyStatus: "PENDING" | SourceItemSafetyDecision;
}
export interface VerifyStorySourceRequest {
  workspaceId: string;
  sourceItemId: string;
  role: StorySourceRole;
  claimNotes?: string | null;
  expectedStoryVersion: number;
}
export interface VerifiedStorySourceResponse {
  storyId: string;
  sourceItemId: string;
  role: StorySourceRole;
  claimNotes: string | null;
  verifiedAt: string;
  verifiedBy: string;
  storyVersion: number;
}
export interface CreateVerifiedStoryFactRequest {
  id: string;
  workspaceId: string;
  statement: string;
  factType: StoryFactType;
  confidence: number;
  sourceRefs: string[];
  expectedStoryVersion: number;
}
export interface VerifiedStoryFactResponse {
  id: string;
  storyId: string;
  statement: string;
  factType: StoryFactType;
  confidence: number;
  status: "VERIFIED";
  sourceRefs: readonly string[];
  createdAt: string;
  verifiedAt: string;
  verifiedBy: string;
  storyVersion: number;
  factsVersion: number;
}
export interface MarkStoryReadyForReviewRequest {
  workspaceId: string;
  expectedStoryVersion: number;
}
export interface StartStoryResearchRequest {
  workspaceId: string;
  expectedStoryVersion: number;
}
export type ReadyForReviewStoryResponse = StoryResponse;
