import type {
  StoredPromptVersion,
} from "../prompt/prompt-version.repository.js";

import type {
  Story,
} from "@mediapilot/domain";

export type StoryContextFactStatus =
  | "UNVERIFIED"
  | "VERIFIED"
  | "DISPUTED"
  | "REJECTED";

export type StoryContextSourceStatus =
  | "ACTIVE"
  | "PAUSED"
  | "BLOCKED";

export type StoryContextSourceSafetyStatus =
  | "PENDING"
  | "SAFE"
  | "BLOCKED";

export interface StoryContextChannelProfileRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly language: string;
  readonly version: number;
}

export interface StoryContextFactRecord {
  readonly id: string;
  readonly storyId: string;
  readonly statement: string;
  readonly status: StoryContextFactStatus;
  readonly sourceRefs: unknown;
}

export interface StoryContextLinkedSourceRecord {
  readonly sourceItemId: string;
  readonly verifiedAt: Date | null;
  readonly verifiedBy: string | null;
}

export interface StoryContextSourceRecord {
  readonly sourceItemId: string;
  readonly workspaceId: string;
  readonly sourceStatus: StoryContextSourceStatus;
  readonly safetyStatus: StoryContextSourceSafetyStatus;
}

export interface StoryContextRecord {
  readonly story: Story;
  readonly channelProfile:
    | StoryContextChannelProfileRecord
    | null;
  readonly facts: readonly StoryContextFactRecord[];
  readonly linkedSources:
    readonly StoryContextLinkedSourceRecord[];
  readonly referencedSources:
    readonly StoryContextSourceRecord[];
  readonly prompt: StoredPromptVersion | null;
}

export interface LoadStoryContextInput {
  readonly workspaceId: string;
  readonly storyId: string;
  readonly promptVersionId: string;
}

export interface StoryContextRepository {
  load(
    input: LoadStoryContextInput,
  ): Promise<StoryContextRecord | null>;
}
