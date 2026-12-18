import {
  DomainError,
  assertPromptVersionIsPublished,
} from "@mediapilot/domain";

import type {
  FindPublishedPromptVersionByIdInput,
  FindPublishedPromptVersionByKeyInput,
  PromptVersionRepository,
  StoredPromptVersion,
} from "./prompt-version.repository.js";

function notFound(
  details: Readonly<Record<string, unknown>>,
): never {
  throw new DomainError(
    "PROMPT_VERSION_NOT_FOUND",
    "The published PromptVersion was not found in the requested Workspace.",
    details,
  );
}

function assertStoredVersionIsPublished(
  stored: StoredPromptVersion,
): StoredPromptVersion {
  assertPromptVersionIsPublished(stored.version);
  return stored;
}

export class GetPublishedPromptVersionById {
  public constructor(
    private readonly repository: PromptVersionRepository,
  ) {}

  public async execute(
    input: FindPublishedPromptVersionByIdInput,
  ): Promise<StoredPromptVersion> {
    const stored = await this.repository.findPublishedById(
      input,
    );

    if (!stored) {
      return notFound({
        workspaceId: input.workspaceId,
        promptVersionId: input.promptVersionId,
      });
    }

    return assertStoredVersionIsPublished(stored);
  }
}

export class GetPublishedPromptVersionByKey {
  public constructor(
    private readonly repository: PromptVersionRepository,
  ) {}

  public async execute(
    input: FindPublishedPromptVersionByKeyInput,
  ): Promise<StoredPromptVersion> {
    const stored =
      await this.repository.findPublishedByKeyAndVersion(
        input,
      );

    if (!stored) {
      return notFound({
        workspaceId: input.workspaceId,
        key: input.key,
        versionNumber: input.versionNumber,
      });
    }

    return assertStoredVersionIsPublished(stored);
  }
}
