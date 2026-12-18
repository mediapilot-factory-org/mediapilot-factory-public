import { createDatabasePool } from "../database.js";
import { publishYoutubeLongformS11PrivateWorkflowV1 } from "../workflow/publish-youtube-longform-private-v1.js";

// Explicit governed operation only; scheduler startup never publishes definitions.
async function main(): Promise<void> {
  const pool = createDatabasePool();
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== "--version=2" && args[0] !== "--version=1")) throw new Error("Unsupported S11 publisher option.");
    const definition = await publishYoutubeLongformS11PrivateWorkflowV1(pool, args[0] === "--version=2" ? 2 : 1);
    console.log(`Published S11 ${definition.key} v${definition.versionNumber} (${definition.contentHash})`);
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error("S11 workflow publication failed.");
  process.exitCode = 1;
});
