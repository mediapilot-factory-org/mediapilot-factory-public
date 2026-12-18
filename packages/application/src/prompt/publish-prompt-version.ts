import {
  DomainError,
  createPromptDefinition,
  createPromptVersion,
  type PromptJsonObject,
} from "@mediapilot/domain";

import {
  computePromptContentHash,
} from "./prompt-content-hash.js";

import type {
  PromptVersionRepository,
  StoredPromptVersion,
} from "./prompt-version.repository.js";

export interface PublishPromptVersionInput {
  readonly definitionId: string;
  readonly versionId: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly purpose: string;
  readonly versionNumber: number;
  readonly sourceStatus: "DRAFT" | "REVIEW";
  readonly content: string;
  readonly inputSchema: PromptJsonObject;
  readonly outputSchema: PromptJsonObject;
  readonly modelPolicy: PromptJsonObject;
  readonly publishedBy: string;
  readonly publishedAt: Date;
  readonly createdAt?: Date;
}

export class PublishPromptVersion {
  public constructor(
    private readonly repository: PromptVersionRepository,
  ) {}

  public async execute(
    input: PublishPromptVersionInput,
  ): Promise<StoredPromptVersion> {
    if (input.sourceStatus !== "REVIEW") {
      throw new DomainError(
        "PROMPT_INVALID_VERSION",
        "Only an explicitly reviewed prompt source can be published.",
        { sourceStatus: input.sourceStatus },
      );
    }

    const createdAt = input.createdAt ?? input.publishedAt;
    const definition = createPromptDefinition({
      id: input.definitionId,
      workspaceId: input.workspaceId,
      key: input.key,
      purpose: input.purpose,
      status: "ACTIVE",
      createdAt,
    });
    const contentHash = computePromptContentHash({
      content: input.content,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      modelPolicy: input.modelPolicy,
    });
    const version = createPromptVersion({
      id: input.versionId,
      promptDefinitionId: definition.id,
      versionNumber: input.versionNumber,
      status: "PUBLISHED",
      content: input.content,
      inputSchema: input.inputSchema,
      outputSchema: input.outputSchema,
      modelPolicy: input.modelPolicy,
      contentHash,
      publishedBy: input.publishedBy,
      publishedAt: input.publishedAt,
      createdAt,
    });

    return this.repository.publish({
      definition,
      version,
    });
  }
}
