export type StoryPromptContextKind =
  | "RESEARCH"
  | "SCRIPT";

export interface StoryContextFactV1 {
  readonly id: string;
  readonly statement: string;
  readonly sourceIds: readonly string[];
}

export interface StoryContextSnapshotV1 {
  readonly version: 1;
  readonly workspaceId: string;
  readonly story: Readonly<{
    id: string;
    channelProfileId: string;
    angle: string;
    promise: string;
    whyNow: string;
    viewerValue: string;
    editorialOpportunityRef: string | null;
    differentiationStatement: string | null;
    audience: string;
    version: number;
    factsVersion: number;
  }>;
  readonly channelProfile: Readonly<{
    id: string;
    language: string;
    version: number;
  }>;
  readonly facts: readonly StoryContextFactV1[];
  readonly authorizedSources: readonly string[];
}

export interface ResearchPromptPayloadV1 {
  readonly story: Readonly<{
    angle: string;
    promise: string;
    whyNow: string;
    viewerValue: string;
  }>;
  readonly facts: readonly StoryContextFactV1[];
  readonly authorizedSources: readonly string[];
}

export interface ScriptEditorialRulesV1 {
  readonly tone?: string;
  readonly forbiddenPatterns?: readonly string[];
}

export interface ScriptPromptPayloadV1 {
  readonly angle: string;
  readonly promise: string;
  readonly whyNow: string;
  readonly viewerValue: string;
  readonly approvedFacts: readonly Readonly<{
    id: string;
    statement: string;
  }>[];
  readonly audience: string;
  readonly targetDurationMinutes: number;
  readonly editorialRules?: ScriptEditorialRulesV1;
}

export type StoryPromptPayloadV1 =
  | ResearchPromptPayloadV1
  | ScriptPromptPayloadV1;

export interface PreparedStoryPromptContextV1 {
  readonly version: 1;
  readonly kind: StoryPromptContextKind;
  readonly snapshot: StoryContextSnapshotV1;
  readonly payload: StoryPromptPayloadV1;
  readonly promptKey: string;
  readonly promptVersionId: string;
  readonly systemInstruction: string;
  readonly developerInstruction: string | null;
  readonly userInstruction: string;
  readonly inputHash: string;
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
  readonly language: string;
  readonly facts: readonly StoryContextFactV1[];
  readonly targetDurationMinutes?: number;
  readonly documentaryDuration?: DocumentaryScriptDurationV1;
  readonly maxTokens: number;
  readonly estimatedTokens: number;
  readonly storyVersion: number;
  readonly factsVersion: number;
}

export interface DocumentaryScriptDurationV1 {
  readonly templateVersionId: string;
  readonly templateContentHash: string;
  readonly targetMs: number;
}

export const documentaryScriptDurationSeconds = Object.freeze({ minimum: 480, maximum: 720 });

export interface PreparedScriptPromptContextV1
  extends PreparedStoryPromptContextV1 {
  readonly kind: "SCRIPT";
  readonly payload: ScriptPromptPayloadV1;
  readonly targetDurationMinutes: number;
}
import type {
  PromptJsonObject,
} from "@mediapilot/domain";
