import {
  createDatabasePool,
} from "../database.js";
import {
  publishYoutubeLongformWorkflowV1,
} from "../workflow/publish-youtube-longform-v1.js";

async function main(): Promise<void> {
  const pool = createDatabasePool();

  try {
    const definition =
      await publishYoutubeLongformWorkflowV1(pool);

    console.log(
      `Published ${definition.key} v${definition.versionNumber} ` +
        `(${definition.contentHash})`,
    );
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
