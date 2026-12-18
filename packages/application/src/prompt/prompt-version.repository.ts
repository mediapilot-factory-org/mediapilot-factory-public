import type {
  PromptDefinition,
  PromptVersion,
} from "@mediapilot/domain";

export interface PublishPromptVersionRecord {
  readonly definition: PromptDefinition;
  readonly version: PromptVersion;
}

export interface StoredPromptVersion {
  readonly definition: PromptDefinition;
  readonly version: PromptVersion;
}

export interface FindPublishedPromptVersionByIdInput {
  readonly workspaceId: string;
  readonly promptVersionId: string;
}

export interface FindPublishedPromptVersionByKeyInput {
  readonly workspaceId: string;
  readonly key: string;
  readonly versionNumber: number;
}

export interface PromptVersionRepository {
  publish(
    input: PublishPromptVersionRecord,
  ): Promise<StoredPromptVersion>;

  findPublishedById(
    input: FindPublishedPromptVersionByIdInput,
  ): Promise<StoredPromptVersion | null>;

  findPublishedByKeyAndVersion(
    input: FindPublishedPromptVersionByKeyInput,
  ): Promise<StoredPromptVersion | null>;
}
