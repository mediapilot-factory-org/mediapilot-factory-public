import {
  createDatabasePool,
} from "../database.js";
import {
  publishYoutubeLongformPreS11WorkflowV2,
} from "../workflow/publish-youtube-longform-pre-s11-v2.js";

async function main(): Promise<void> {
  const pool = createDatabasePool();

  try {
    const definition =
      await publishYoutubeLongformPreS11WorkflowV2(pool);

    console.log(
      `Published PRE-S11 ${definition.key} ` +
        `v${definition.versionNumber} ` +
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
