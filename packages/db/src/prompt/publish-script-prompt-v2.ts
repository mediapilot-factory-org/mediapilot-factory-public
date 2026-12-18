import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PublishPromptVersion,
  createPromptDefinitionId,
  createPromptVersionId,
  type StoredPromptVersion,
} from "@mediapilot/application";
import type { Pool } from "pg";

import {
  PostgresPromptVersionRepository,
} from "./postgres-prompt-version.repository.js";
import {
  loadPromptSourceV1,
  type PromptSourceV1,
} from "./prompt-source.js";

const packageRoot = dirname(
  dirname(dirname(fileURLToPath(import.meta.url))),
);

export const defaultScriptPromptV2Directory = join(
  packageRoot,
  "prompts",
  "v2",
);
export const scriptPromptV2Key = "script.youtube-long.fr" as const;
export const scriptPromptV2VersionNumber = 2 as const;
export const scriptPromptV2ProviderFamily = "OpenAI" as const;
export const scriptPromptV2Model = "GPT-5.6 Luna" as const;

export interface PublishScriptPromptV2Options {
  readonly workspaceId: string;
  readonly publishedBy: string;
  readonly publishedAt?: Date;
  readonly promptDirectory?: string;
}

export async function loadScriptPromptSourceV2(
  promptDirectory = defaultScriptPromptV2Directory,
): Promise<PromptSourceV1> {
  const source = await loadPromptSourceV1(
    join(promptDirectory, "script.youtube-long.fr.md"),
    promptDirectory,
  );

  if (
    source.key !== scriptPromptV2Key ||
    source.version !== scriptPromptV2VersionNumber ||
    source.status !== "REVIEW" ||
    source.modelPolicy["providerFamily"] !==
      scriptPromptV2ProviderFamily ||
    source.modelPolicy["model"] !== scriptPromptV2Model
  ) {
    throw new Error(
      "Script PromptVersion v2 must be reviewed and identify OpenAI GPT-5.6 Luna.",
    );
  }

  return source;
}

export async function publishScriptPromptV2(
  pool: Pool,
  options: PublishScriptPromptV2Options,
): Promise<StoredPromptVersion> {
  const workspaceId = options.workspaceId.trim();
  const publishedBy = options.publishedBy.trim();

  if (workspaceId === "" || publishedBy === "") {
    throw new Error(
      "workspaceId and publishedBy are required to publish Script PromptVersion v2",
    );
  }

  const source = await loadScriptPromptSourceV2(
    options.promptDirectory,
  );
  const publisher = new PublishPromptVersion(
    new PostgresPromptVersionRepository(pool),
  );

  return publisher.execute({
    definitionId: createPromptDefinitionId(
      workspaceId,
      source.key,
    ),
    versionId: createPromptVersionId(
      workspaceId,
      source.key,
      source.version,
    ),
    workspaceId,
    key: source.key,
    purpose: source.purpose,
    versionNumber: source.version,
    sourceStatus: source.status,
    content: source.content,
    inputSchema: source.inputSchema,
    outputSchema: source.outputSchema,
    modelPolicy: source.modelPolicy,
    publishedBy,
    publishedAt: options.publishedAt ?? new Date(),
  });
}
