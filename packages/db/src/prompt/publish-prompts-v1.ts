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
  loadPromptSourcesV1,
} from "./prompt-source.js";

export interface PublishPromptsV1Options {
  readonly workspaceId: string;
  readonly publishedBy: string;
  readonly publishedAt?: Date;
  readonly promptDirectory?: string;
}

export async function publishPromptsV1(
  pool: Pool,
  options: PublishPromptsV1Options,
): Promise<readonly StoredPromptVersion[]> {
  const workspaceId = options.workspaceId.trim();
  const publishedBy = options.publishedBy.trim();

  if (workspaceId === "" || publishedBy === "") {
    throw new Error(
      "workspaceId and publishedBy are required to publish prompts v1",
    );
  }

  const sources = await loadPromptSourcesV1(
    options.promptDirectory,
  );
  const publishedAt = options.publishedAt ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const publisher = new PublishPromptVersion(
      new PostgresPromptVersionRepository(client),
    );
    const stored: StoredPromptVersion[] = [];

    for (const source of sources) {
      stored.push(
        await publisher.execute({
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
          publishedAt,
        }),
      );
    }

    await client.query("COMMIT");
    return Object.freeze(stored);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
