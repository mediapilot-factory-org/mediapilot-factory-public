import {
  createDatabasePool,
} from "../database.js";
import {
  publishPromptsV1,
} from "../prompt/publish-prompts-v1.js";

async function main(): Promise<void> {
  const workspaceId =
    process.env.MEDIAPILOT_PROMPT_WORKSPACE_ID;
  const publishedBy =
    process.env.MEDIAPILOT_PROMPT_PUBLISHED_BY;

  if (!workspaceId || !publishedBy) {
    throw new Error(
      "MEDIAPILOT_PROMPT_WORKSPACE_ID and " +
        "MEDIAPILOT_PROMPT_PUBLISHED_BY are required",
    );
  }

  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  if (
    !uuidPattern.test(workspaceId) ||
    !uuidPattern.test(publishedBy)
  ) {
    throw new Error(
      "Prompt publication Workspace and publisher must be UUIDs",
    );
  }

  const pool = createDatabasePool();

  try {
    const prompts = await publishPromptsV1(pool, {
      workspaceId,
      publishedBy,
    });

    for (const prompt of prompts) {
      console.log(
        `Published ${prompt.definition.key} ` +
          `v${prompt.version.versionNumber} ` +
          `definition=${prompt.definition.id} ` +
          `version=${prompt.version.id} ` +
          `hash=${prompt.version.contentHash}`,
      );
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
