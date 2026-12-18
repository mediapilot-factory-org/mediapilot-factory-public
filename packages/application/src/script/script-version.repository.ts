import type {
  ScriptFactMapV1,
  ScriptOutputV1,
  ScriptUnitType,
  ScriptVersion,
} from "@mediapilot/domain";

import type {
  PreparedScriptPromptContextV1,
} from "../story/story-prompt-context.js";

export interface PersistScriptUnitInput {
  readonly id: string;
  readonly position: number;
  readonly unitType: ScriptUnitType;
  readonly text: string;
  readonly visualIntent: string;
  readonly factIds: readonly string[];
  readonly estimatedDurationMs: number;
}

export interface PersistScriptVersionInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly storyId: string;
  readonly formatKey: string;
  readonly promptVersionId: string;
  readonly providerRunId: string | null;
  readonly editorialRevisionKey?: string;
  readonly language: string;
  readonly storyVersion: number;
  readonly factsVersion: number;
  readonly verifiedFactIds: readonly string[];
  readonly promptContext: PreparedScriptPromptContextV1;
  readonly outputSchemaId: string;
  readonly inputHash: string;
  readonly outputHash: string;
  readonly structuredOutput: ScriptOutputV1;
  readonly titleCandidate: string;
  readonly scriptText: string;
  readonly wordCount: number;
  readonly estimatedDurationMs: number;
  readonly factMap: ScriptFactMapV1;
  readonly status: "REVIEW";
  readonly units: readonly PersistScriptUnitInput[];
}

export interface ScriptVersionRepository {
  persist(
    input: PersistScriptVersionInput,
  ): Promise<ScriptVersion>;
}
